// Three.js r187 - Node System

// global
diagnostic( off, derivative_uniformity );


// directives


// structs

struct OutputStruct {
	@location( 0 ) color: vec4<f32>
};
var<private> output : OutputStruct;

// uniforms
@binding( 1 ) @group( 1 ) var nodeUniform26_sampler : sampler;
@binding( 2 ) @group( 1 ) var nodeUniform26 : texture_2d<f32>;
@binding( 3 ) @group( 1 ) var nodeUniform27_sampler : sampler;
@binding( 4 ) @group( 1 ) var nodeUniform27 : texture_2d<f32>;
@binding( 5 ) @group( 1 ) var nodeUniform32_sampler : sampler;
@binding( 6 ) @group( 1 ) var nodeUniform32 : texture_cube<f32>;

struct objectStruct {
	nodeUniform0 : vec3<f32>,
	nodeUniform1 : f32,
	nodeUniform2 : f32,
	nodeUniform3 : f32,
	nodeUniform5 : mat3x3<f32>,
	nodeUniform6 : f32,
	nodeUniform7 : vec3<f32>,
	nodeUniform8 : f32,
	nodeUniform9 : f32,
	nodeUniform10 : f32,
	nodeUniform11 : f32,
	nodeUniform12 : vec3<f32>,
	nodeUniform13 : f32,
	nodeUniform14 : vec3<f32>,
	nodeUniform15 : f32,
	nodeUniform16 : mat4x4<f32>,
	nodeUniform17 : f32,
	nodeUniform19 : f32,
	nodeUniform20 : f32,
	nodeUniform25 : mat4x4<f32>,
	nodeUniform33 : mat4x4<f32>,
	nodeUniform35 : f32,
	nodeUniform36 : f32
};
@binding( 0 ) @group( 1 )
var<uniform> object : objectStruct;

struct renderStruct {
	nodeUniform18 : f32,
	cameraProjectionMatrix : mat4x4<f32>,
	cameraViewMatrix : mat4x4<f32>,
	cameraWorldMatrix : mat4x4<f32>,
	nodeUniform30 : vec3<f32>,
	nodeUniform31 : vec3<f32>,
	nodeUniform28 : vec3<f32>,
	nodeUniform29 : vec3<f32>,
	cameraPosition : vec3<f32>,
	nodeUniform22 : vec2<f32>
};
@binding( 0 ) @group( 0 )
var<uniform> render : renderStruct;

// vars
var<private> DiffuseColor : vec4<f32>;
var<private> Metalness : f32;
var<private> Roughness : f32;
var<private> normalViewGeometry : vec3<f32>;
var<private> IOR : f32;
var<private> SpecularColor : vec3<f32>;
var<private> SpecularColorBlended : vec3<f32>;
var<private> SpecularF90 : f32;
var<private> DiffuseContribution : vec3<f32>;
var<private> Transmission : f32;
var<private> Thickness : f32;
var<private> AttenuationDistance : f32;
var<private> AttenuationColor : vec3<f32>;
var<private> Dispersion : f32;
var<private> EmissiveColor : vec3<f32>;
var<private> Output : vec4<f32>;
var<private> nodeVar0 : vec4<f32>;
var<private> nodeVar1 : vec3<f32>;
var<private> normalView : vec3<f32>;
var<private> normalWorld : vec3<f32>;
var<private> nodeVar4 : vec2<f32>;
var<private> nodeVar5 : vec4<f32>;
var<private> nodeVar6 : vec4<f32>;
var<private> nodeVar7 : vec4<f32>;
var<private> nodeVar8 : vec4<f32>;
var<private> nodeVar9 : vec4<f32>;
var<private> nodeVar10 : vec4<f32>;
var<private> nodeVar11 : vec4<f32>;
var<private> nodeVar12 : vec4<f32>;
var<private> nodeVar13 : vec2<f32>;
var<private> positionViewDirection : vec3<f32>;
var<private> nodeVar14 : vec2<f32>;
var<private> singleScatteringDielectric : vec3<f32>;
var<private> multiScatteringDielectric : vec3<f32>;
var<private> nodeVar15 : vec3<f32>;
var<private> directDiffuse : vec3<f32>;
var<private> directSpecular : vec3<f32>;
var<private> irradiance : vec3<f32>;
var<private> radiance : vec3<f32>;
var<private> nodeVar16 : vec4<f32>;
var<private> iblIrradiance : vec3<f32>;
var<private> nodeVar17 : vec4<f32>;
var<private> nodeVar18 : vec3<f32>;
var<private> indirectDiffuse : vec3<f32>;
var<private> singleScatteringMetallic : vec3<f32>;
var<private> multiScatteringMetallic : vec3<f32>;
var<private> nodeVar19 : vec3<f32>;
var<private> nodeVar20 : vec3<f32>;
var<private> indirectSpecular : vec3<f32>;
var<private> ambientOcclusion : f32;
var<private> totalDiffuse : vec3<f32>;
var<private> totalSpecular : vec3<f32>;
var<private> outgoingLight : vec3<f32>;

// codes
fn fn48 ( x : f32 ) -> i32 {

	var nodeVar0 : f32;

	nodeVar0 = x;

	return i32( floor( nodeVar0 ) );

}


fn fn65 ( t : f32 ) -> f32 {

	var nodeVar0 : f32;

	nodeVar0 = t;

	return ( ( ( nodeVar0 * nodeVar0 ) * nodeVar0 ) * ( ( nodeVar0 * ( ( nodeVar0 * 6.0 ) - 15.0 ) ) + 10.0 ) );

}


fn fn61 ( x : u32, k : i32 ) -> u32 {

	var nodeVar0 : i32;
	var nodeVar1 : u32;

	nodeVar0 = k;
	nodeVar1 = x;

	return ( ( nodeVar1 << u32( nodeVar0 ) ) | ( nodeVar1 >> u32( ( 32 - nodeVar0 ) ) ) );

}


fn fn63 ( a : u32, b : u32, c : u32 ) -> u32 {

	var nodeVar0 : u32;
	var nodeVar1 : u32;
	var nodeVar2 : u32;

	nodeVar0 = c;
	nodeVar1 = b;
	nodeVar2 = a;
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - fn61( nodeVar1, 14 ) );
	nodeVar2 = ( nodeVar2 ^ nodeVar0 );
	nodeVar2 = ( nodeVar2 - fn61( nodeVar0, 11 ) );
	nodeVar1 = ( nodeVar1 ^ nodeVar2 );
	nodeVar1 = ( nodeVar1 - fn61( nodeVar2, 25 ) );
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - fn61( nodeVar1, 16 ) );
	nodeVar2 = ( nodeVar2 ^ nodeVar0 );
	nodeVar2 = ( nodeVar2 - fn61( nodeVar0, 4 ) );
	nodeVar1 = ( nodeVar1 ^ nodeVar2 );
	nodeVar1 = ( nodeVar1 - fn61( nodeVar2, 14 ) );
	nodeVar0 = ( nodeVar0 ^ nodeVar1 );
	nodeVar0 = ( nodeVar0 - fn61( nodeVar1, 24 ) );

	return nodeVar0;

}


fn fn68 ( x : i32, y : i32, z : i32 ) -> u32 {

	var nodeVar0 : i32;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : u32;
	var nodeVar4 : u32;
	var nodeVar5 : u32;
	var nodeVar6 : u32;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = 3u;
	nodeVar4 = 0u;
	nodeVar5 = 0u;
	nodeVar6 = 0u;
	nodeVar6 = ( ( 3735928559u + ( nodeVar3 << 2u ) ) + 13u );
	nodeVar5 = nodeVar6;
	nodeVar4 = nodeVar5;
	nodeVar4 = ( nodeVar4 + u32( nodeVar2 ) );
	nodeVar5 = ( nodeVar5 + u32( nodeVar1 ) );
	nodeVar6 = ( nodeVar6 + u32( nodeVar0 ) );

	return fn63( nodeVar4, nodeVar5, nodeVar6 );

}


fn fn72 ( x : i32, y : i32, z : i32 ) -> vec3<u32> {

	var nodeVar0 : i32;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : u32;
	var nodeVar4 : vec3<u32>;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = fn68( nodeVar2, nodeVar1, nodeVar0 );
	nodeVar4 = vec3<u32>( 0u, 0u, 0u );
	nodeVar4.x = ( nodeVar3 & 255u );
	nodeVar4.y = ( ( nodeVar3 >> 8u ) & 255u );
	nodeVar4.z = ( ( nodeVar3 >> 16u ) & 255u );

	return nodeVar4;

}


fn fn46 ( b : bool, t : f32, f : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : bool;
	var nodeVar3 : f32;

	nodeVar0 = f;
	nodeVar1 = t;
	nodeVar2 = b;

	return select( nodeVar0, nodeVar1, nodeVar2 );

}


fn fn47 ( val : f32, b : bool ) -> f32 {

	var nodeVar0 : bool;
	var nodeVar1 : f32;
	var nodeVar2 : f32;

	nodeVar0 = b;
	nodeVar1 = val;

	return select( nodeVar1, ( - nodeVar1 ), nodeVar0 );

}


fn fn54 ( hash : u32, x : f32, y : f32, z : f32 ) -> f32 {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : u32;
	var nodeVar4 : u32;
	var nodeVar5 : f32;
	var nodeVar6 : f32;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = hash;
	nodeVar4 = ( nodeVar3 & 15u );
	nodeVar5 = fn46( ( nodeVar4 < 8u ), nodeVar2, nodeVar1 );
	nodeVar6 = fn46( ( nodeVar4 < 4u ), nodeVar1, fn46( ( ( nodeVar4 == 12u ) || ( nodeVar4 == 14u ) ), nodeVar2, nodeVar0 ) );

	return ( fn47( nodeVar5, bool( ( nodeVar4 & 1u ) ) ) + fn47( nodeVar6, bool( ( nodeVar4 & 2u ) ) ) );

}


fn fn56 ( hash : vec3<u32>, x : f32, y : f32, z : f32 ) -> vec3<f32> {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : vec3<u32>;

	nodeVar0 = z;
	nodeVar1 = y;
	nodeVar2 = x;
	nodeVar3 = hash;

	return vec3<f32>( fn54( nodeVar3.x, nodeVar2, nodeVar1, nodeVar0 ), fn54( nodeVar3.y, nodeVar2, nodeVar1, nodeVar0 ), fn54( nodeVar3.z, nodeVar2, nodeVar1, nodeVar0 ) );

}


fn fn52 ( v0 : vec3<f32>, v1 : vec3<f32>, v2 : vec3<f32>, v3 : vec3<f32>, v4 : vec3<f32>, v5 : vec3<f32>, v6 : vec3<f32>, v7 : vec3<f32>, s : f32, t : f32, r : f32 ) -> vec3<f32> {

	var nodeVar0 : f32;
	var nodeVar1 : f32;
	var nodeVar2 : f32;
	var nodeVar3 : vec3<f32>;
	var nodeVar4 : vec3<f32>;
	var nodeVar5 : vec3<f32>;
	var nodeVar6 : vec3<f32>;
	var nodeVar7 : vec3<f32>;
	var nodeVar8 : vec3<f32>;
	var nodeVar9 : vec3<f32>;
	var nodeVar10 : vec3<f32>;
	var nodeVar11 : f32;
	var nodeVar12 : f32;
	var nodeVar13 : f32;

	nodeVar0 = r;
	nodeVar1 = t;
	nodeVar2 = s;
	nodeVar3 = v7;
	nodeVar4 = v6;
	nodeVar5 = v5;
	nodeVar6 = v4;
	nodeVar7 = v3;
	nodeVar8 = v2;
	nodeVar9 = v1;
	nodeVar10 = v0;
	nodeVar11 = ( 1.0 - nodeVar2 );
	nodeVar12 = ( 1.0 - nodeVar1 );
	nodeVar13 = ( 1.0 - nodeVar0 );

	return ( ( vec3<f32>( nodeVar13 ) * ( ( vec3<f32>( nodeVar12 ) * ( ( nodeVar10 * vec3<f32>( nodeVar11 ) ) + ( nodeVar9 * vec3<f32>( nodeVar2 ) ) ) ) + ( vec3<f32>( nodeVar1 ) * ( ( nodeVar8 * vec3<f32>( nodeVar11 ) ) + ( nodeVar7 * vec3<f32>( nodeVar2 ) ) ) ) ) ) + ( vec3<f32>( nodeVar0 ) * ( ( vec3<f32>( nodeVar12 ) * ( ( nodeVar6 * vec3<f32>( nodeVar11 ) ) + ( nodeVar5 * vec3<f32>( nodeVar2 ) ) ) ) + ( vec3<f32>( nodeVar1 ) * ( ( nodeVar4 * vec3<f32>( nodeVar11 ) ) + ( nodeVar3 * vec3<f32>( nodeVar2 ) ) ) ) ) ) );

}


fn fn60 ( v : vec3<f32> ) -> vec3<f32> {

	var nodeVar0 : vec3<f32>;

	nodeVar0 = v;

	return ( vec3<f32>( 0.982 ) * nodeVar0 );

}


fn fn76 ( p : vec3<f32> ) -> vec3<f32> {

	var nodeVar0 : vec3<f32>;
	var nodeVar1 : i32;
	var nodeVar2 : i32;
	var nodeVar3 : i32;
	var nodeVar4 : f32;
	var nodeVar5 : f32;
	var nodeVar6 : f32;
	var nodeVar7 : f32;
	var nodeVar8 : f32;
	var nodeVar9 : f32;
	var nodeVar10 : f32;
	var nodeVar11 : f32;
	var nodeVar12 : f32;
	var nodeVar13 : vec3<f32>;

	nodeVar0 = p;
	nodeVar1 = 0;
	nodeVar2 = 0;
	nodeVar3 = 0;
	nodeVar4 = nodeVar0.x;
	nodeVar1 = fn48( nodeVar4 );
	nodeVar5 = ( nodeVar4 - f32( nodeVar1 ) );
	nodeVar6 = nodeVar0.y;
	nodeVar2 = fn48( nodeVar6 );
	nodeVar7 = ( nodeVar6 - f32( nodeVar2 ) );
	nodeVar8 = nodeVar0.z;
	nodeVar3 = fn48( nodeVar8 );
	nodeVar9 = ( nodeVar8 - f32( nodeVar3 ) );
	nodeVar10 = fn65( nodeVar5 );
	nodeVar11 = fn65( nodeVar7 );
	nodeVar12 = fn65( nodeVar9 );
	nodeVar13 = fn52( fn56( fn72( nodeVar1, nodeVar2, nodeVar3 ), nodeVar5, nodeVar7, nodeVar9 ), fn56( fn72( ( nodeVar1 + 1 ), nodeVar2, nodeVar3 ), ( nodeVar5 - 1.0 ), nodeVar7, nodeVar9 ), fn56( fn72( nodeVar1, ( nodeVar2 + 1 ), nodeVar3 ), nodeVar5, ( nodeVar7 - 1.0 ), nodeVar9 ), fn56( fn72( ( nodeVar1 + 1 ), ( nodeVar2 + 1 ), nodeVar3 ), ( nodeVar5 - 1.0 ), ( nodeVar7 - 1.0 ), nodeVar9 ), fn56( fn72( nodeVar1, nodeVar2, ( nodeVar3 + 1 ) ), nodeVar5, nodeVar7, ( nodeVar9 - 1.0 ) ), fn56( fn72( ( nodeVar1 + 1 ), nodeVar2, ( nodeVar3 + 1 ) ), ( nodeVar5 - 1.0 ), nodeVar7, ( nodeVar9 - 1.0 ) ), fn56( fn72( nodeVar1, ( nodeVar2 + 1 ), ( nodeVar3 + 1 ) ), nodeVar5, ( nodeVar7 - 1.0 ), ( nodeVar9 - 1.0 ) ), fn56( fn72( ( nodeVar1 + 1 ), ( nodeVar2 + 1 ), ( nodeVar3 + 1 ) ), ( nodeVar5 - 1.0 ), ( nodeVar7 - 1.0 ), ( nodeVar9 - 1.0 ) ), nodeVar10, nodeVar11, nodeVar12 );

	return fn60( nodeVar13 );

}


fn fn124 ( n : vec3<f32>, v : vec3<f32>, thickness : f32, ior : f32, modelMatrix : mat4x4<f32> ) -> vec3<f32> {

	


	return ( normalize( refract( ( - v ), normalize( n ), ( 1.0 / ior ) ) ) * ( vec3<f32>( thickness ) * vec3<f32>( length( modelMatrix[ 0u ].xyz ), length( modelMatrix[ 1u ].xyz ), length( modelMatrix[ 2u ].xyz ) ) ) );

}


fn fn125 ( roughness : f32, ior : f32 ) -> f32 {

	


	return ( roughness * clamp( ( ( ior * 2.0 ) - 2.0 ), 0.0, 1.0 ) );

}


fn fn126 ( transmissionDistance : f32, attenuationColor : vec3<f32>, attenuationDistance : f32 ) -> vec3<f32> {

	


	if ( ( attenuationDistance != 0.0 ) ) {

		return exp( ( ( - ( ( - log( attenuationColor ) ) / vec3<f32>( attenuationDistance ) ) ) * vec3<f32>( transmissionDistance ) ) );

	}


	return vec3<f32>( 1.0, 1.0, 1.0 );

}


fn fn110 ( alpha : f32, dotNL : f32, dotNV : f32 ) -> f32 {

	

	let nodeConst0 = ( alpha * alpha );

	return ( 0.5 / max( ( ( dotNL * sqrt( ( nodeConst0 + ( ( 1.0 - nodeConst0 ) * ( dotNV * dotNV ) ) ) ) ) + ( dotNV * sqrt( ( nodeConst0 + ( ( 1.0 - nodeConst0 ) * ( dotNL * dotNL ) ) ) ) ) ), 0.000001 ) );

}


fn fn112 ( alpha : f32, dotNH : f32 ) -> f32 {

	

	let nodeConst0 = ( alpha * alpha );
	let nodeConst1 = ( 1.0 - ( ( dotNH * dotNH ) * ( 1.0 - nodeConst0 ) ) );

	return ( ( nodeConst0 / ( nodeConst1 * nodeConst1 ) ) * 0.3183098861837907 );

}




@fragment
fn main( @location( 0 ) v_normalViewGeometry : vec3<f32>,
	@location( 1 ) v_positionWorld : vec3<f32>,
	@location( 2 ) v_positionViewDirection : vec3<f32>,
	@builtin( front_facing ) isFront : bool ) -> OutputStruct {

	// flow
	// code

	DiffuseColor = vec4<f32>( object.nodeUniform0, 1.0 );
	DiffuseColor.w = ( DiffuseColor.w * object.nodeUniform1 );
	DiffuseColor.w = 1.0;
	Metalness = object.nodeUniform2;
	normalViewGeometry = normalize( v_normalViewGeometry );
	let nodeConst0 = max( abs( dpdx( normalViewGeometry ) ), abs( - dpdy( normalViewGeometry ) ) );
	Roughness = min( ( max( object.nodeUniform3, 0.045 ) + max( max( nodeConst0.x, nodeConst0.y ), nodeConst0.z ) ), 1.0 );
	IOR = object.nodeUniform6;
	let nodeConst1 = ( ( IOR - 1.0 ) / ( IOR + 1.0 ) );
	SpecularColor = ( min( ( vec3<f32>( ( nodeConst1 * nodeConst1 ) ) * object.nodeUniform7 ), vec3<f32>( 1.0, 1.0, 1.0 ) ) * vec3<f32>( object.nodeUniform8 ) );
	SpecularColorBlended = mix( SpecularColor, DiffuseColor.xyz, Metalness );
	SpecularF90 = mix( object.nodeUniform8, 1.0, Metalness );
	DiffuseContribution = ( DiffuseColor.xyz * vec3<f32>( ( 1.0 - object.nodeUniform2 ) ) );
	Transmission = object.nodeUniform9;
	Thickness = object.nodeUniform10;
	AttenuationDistance = object.nodeUniform11;
	AttenuationColor = object.nodeUniform12;
	Dispersion = object.nodeUniform13;
	EmissiveColor = ( object.nodeUniform14 * vec3<f32>( object.nodeUniform15 ) );
	nodeVar0 = vec4<f32>( 0.0, 0.0, 0.0, 1.0 );
	nodeVar1 = vec3<f32>( 0.0, 0.0, 0.0 );
	var nodeVar2 : vec3<f32> = v_positionWorld;
	normalView = normalize( ( ( normalViewGeometry * vec3<f32>( ( ( f32( isFront ) * 2.0 ) - 1.0 ) ) ) + ( ( ( fn76( ( ( nodeVar2 * vec3<f32>( object.nodeUniform17 ) ) + vec3<f32>( 0.0, ( render.nodeUniform18 * object.nodeUniform19 ), 0.0 ) ) ) * vec3<f32>( 1.0 ) ) + vec3<f32>( 0.0 ) ) * vec3<f32>( object.nodeUniform20 ) ) ) );
	normalWorld = normalize( ( vec4<f32>( normalView, 0.0 ) * render.cameraViewMatrix ).xyz );
	let cameraViewport = vec4<f32>( 0.0, 0.0, render.nodeUniform22.x, render.nodeUniform22.y );
	var nodeVar3 : vec4<f32> = cameraViewport;

	for ( var i : i32 = 0; i < 3; i ++ ) {

		let nodeConst2 = normalize( ( render.cameraPosition - nodeVar2 ) );
		let nodeConst3 = ( ( IOR - 1.0 ) * ( Dispersion * 0.025 ) );
		let nodeConst4 = fn124( normalWorld, nodeConst2, Thickness, vec3<f32>( ( IOR - nodeConst3 ), IOR, ( IOR + nodeConst3 ) )[ i ], object.nodeUniform25 );
		let nodeConst5 = ( render.cameraProjectionMatrix * ( render.cameraViewMatrix * vec4<f32>( ( nodeVar2 + nodeConst4 ), 1.0 ) ) );
		nodeVar4 = ( nodeConst5.xy / vec2<f32>( nodeConst5.w ) );
		nodeVar4 = ( nodeVar4 + vec2<f32>( 1.0 ) );
		nodeVar4 = ( nodeVar4 / vec2<f32>( 2.0 ) );
		nodeVar4 = vec2<f32>( nodeVar4.x, ( 1.0 - nodeVar4.y ) );
		let nodeConst6 = ( ( ( nodeVar4 * nodeVar3.zw ) + nodeVar3.xy ) / render.nodeUniform22 );
		let nodeConst7 = ( log2( nodeVar3.z ) * fn125( Roughness, vec3<f32>( ( IOR - nodeConst3 ), IOR, ( IOR + nodeConst3 ) )[ i ] ) );
		let nodeConst8 = vec4<f32>( vec2<f32>( textureDimensions( nodeUniform26, i32( nodeConst7 ) ) ), vec2<f32>( textureDimensions( nodeUniform26, i32( ( nodeConst7 + 1.0 ) ) ) ) );
		let nodeConst9 = ( ( vec4<f32>( vec3<f32>( nodeConst6, 0.0 ), 1.0 ).xyxy * nodeConst8 ) + vec4<f32>( 0.5 ) );
		let nodeConst10 = fract( nodeConst9 );
		let nodeConst11 = ( vec4<f32>( 0.16666666666666666 ) * ( ( nodeConst10 * ( nodeConst10 * ( ( vec4<f32>( 3.0 ) * nodeConst10 ) - vec4<f32>( 6.0 ) ) ) ) + vec4<f32>( 4.0 ) ) );
		let nodeConst12 = ( ( vec4<f32>( 0.16666666666666666 ) * ( ( nodeConst10 * ( ( nodeConst10 * ( ( - nodeConst10 ) + vec4<f32>( 3.0 ) ) ) - vec4<f32>( 3.0 ) ) ) + vec4<f32>( 1.0 ) ) ) + nodeConst11 );
		let nodeConst13 = floor( nodeConst9 );
		let nodeConst14 = ( vec4<f32>( 1.0 ) / nodeConst8 );
		let nodeConst15 = ( ( ( nodeConst13 + ( vec4<f32>( -1.0 ) + ( nodeConst11 / nodeConst12 ) ) ) - vec4<f32>( 0.5 ) ) * nodeConst14 );
		let nodeConst16 = floor( nodeConst7 );
		nodeVar5 = textureSampleLevel( nodeUniform26, nodeUniform26_sampler, nodeConst15.xy, nodeConst16 );
		let nodeConst17 = ( vec4<f32>( 0.16666666666666666 ) * pow( nodeConst10, vec4<f32>( 3.0 ) ) );
		let nodeConst18 = ( ( vec4<f32>( 0.16666666666666666 ) * ( ( nodeConst10 * ( ( nodeConst10 * ( ( vec4<f32>( -3.0 ) * nodeConst10 ) + vec4<f32>( 3.0 ) ) ) + vec4<f32>( 3.0 ) ) ) + vec4<f32>( 1.0 ) ) ) + nodeConst17 );
		let nodeConst19 = ( ( ( nodeConst13 + ( vec4<f32>( 1.0 ) + ( nodeConst17 / nodeConst18 ) ) ) - vec4<f32>( 0.5 ) ) * nodeConst14 );
		nodeVar6 = textureSampleLevel( nodeUniform26, nodeUniform26_sampler, vec2<f32>( nodeConst19.xy.x, nodeConst15.xy.y ), nodeConst16 );
		nodeVar7 = textureSampleLevel( nodeUniform26, nodeUniform26_sampler, vec2<f32>( nodeConst15.xy.x, nodeConst19.xy.y ), nodeConst16 );
		nodeVar8 = textureSampleLevel( nodeUniform26, nodeUniform26_sampler, nodeConst19.xy, nodeConst16 );
		let nodeConst20 = ceil( nodeConst7 );
		nodeVar9 = textureSampleLevel( nodeUniform26, nodeUniform26_sampler, nodeConst15.zw, nodeConst20 );
		nodeVar10 = textureSampleLevel( nodeUniform26, nodeUniform26_sampler, vec2<f32>( nodeConst19.zw.x, nodeConst15.zw.y ), nodeConst20 );
		nodeVar11 = textureSampleLevel( nodeUniform26, nodeUniform26_sampler, vec2<f32>( nodeConst15.zw.x, nodeConst19.zw.y ), nodeConst20 );
		nodeVar12 = textureSampleLevel( nodeUniform26, nodeUniform26_sampler, nodeConst19.zw, nodeConst20 );
		let nodeConst21 = mix( ( ( vec4<f32>( nodeConst12.xy.y ) * ( ( vec4<f32>( nodeConst12.xy.x ) * nodeVar5 ) + ( vec4<f32>( nodeConst18.xy.x ) * nodeVar6 ) ) ) + ( vec4<f32>( nodeConst18.xy.y ) * ( ( vec4<f32>( nodeConst12.xy.x ) * nodeVar7 ) + ( vec4<f32>( nodeConst18.xy.x ) * nodeVar8 ) ) ) ), ( ( vec4<f32>( nodeConst12.zw.y ) * ( ( vec4<f32>( nodeConst12.zw.x ) * nodeVar9 ) + ( vec4<f32>( nodeConst18.zw.x ) * nodeVar10 ) ) ) + ( vec4<f32>( nodeConst18.zw.y ) * ( ( vec4<f32>( nodeConst12.zw.x ) * nodeVar11 ) + ( vec4<f32>( nodeConst18.zw.x ) * nodeVar12 ) ) ) ), fract( nodeConst7 ) );
		nodeVar0[ i ] = nodeConst21[ i ];
		nodeVar0.w = ( nodeVar0.w + nodeConst21.w );
		nodeVar1[ i ] = ( DiffuseContribution[ i ] * fn126( length( nodeConst4 ), AttenuationColor, AttenuationDistance )[ i ] );

	}

	nodeVar0.w = ( nodeVar0.w / 3.0 );
	let nodeConst2 = normalize( ( render.cameraPosition - nodeVar2 ) );
	nodeVar13 = textureSample( nodeUniform27, nodeUniform27_sampler, vec2<f32>( Roughness, clamp( dot( normalWorld, nodeConst2 ), 0.0, 1.0 ) ) ).xy;
	let nodeConst22 = vec4<f32>( ( ( vec3<f32>( 1.0 ) - ( ( SpecularColorBlended * vec3<f32>( nodeVar13.x ) ) + vec3<f32>( ( SpecularF90 * nodeVar13.y ) ) ) ) * ( nodeVar1 * nodeVar0.xyz ) ), ( 1.0 - ( ( 1.0 - nodeVar0.w ) * ( ( ( nodeVar1.x + nodeVar1.y ) + nodeVar1.z ) / 3.0 ) ) ) );
	DiffuseColor.w = ( DiffuseColor.w * mix( 1.0, nodeConst22.w, Transmission ) );
	positionViewDirection = normalize( v_positionViewDirection );
	nodeVar14 = textureSample( nodeUniform27, nodeUniform27_sampler, vec2<f32>( Roughness, clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) ).xy;
	let dfg = nodeVar14;
	let multiScatteringCompensation = ( ( SpecularColorBlended * vec3<f32>( ( ( 1.0 / ( dfg.x + dfg.y ) ) - 1.0 ) ) ) + vec3<f32>( 1.0 ) );
	singleScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );
	multiScatteringDielectric = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst23 = ( ( SpecularColor * vec3<f32>( dfg.x ) ) + vec3<f32>( ( SpecularF90 * dfg.y ) ) );
	singleScatteringDielectric = ( singleScatteringDielectric + nodeConst23 );
	let nodeConst24 = ( SpecularColor + ( ( vec3<f32>( 1.0 ) - SpecularColor ) * vec3<f32>( 0.047619 ) ) );
	let nodeConst25 = ( 1.0 - ( dfg.x + dfg.y ) );
	multiScatteringDielectric = ( multiScatteringDielectric + ( ( ( nodeConst23 * nodeConst24 ) / ( vec3<f32>( 1.0 ) - ( vec3<f32>( nodeConst25 ) * nodeConst24 ) ) ) * vec3<f32>( nodeConst25 ) ) );
	let nodeConst26 = normalize( ( render.cameraViewMatrix * vec4<f32>( ( render.nodeUniform28 - render.nodeUniform29 ), 0.0 ) ).xyz );
	nodeVar15 = ( vec3<f32>( clamp( dot( normalView, nodeConst26 ), 0.0, 1.0 ) ) * render.nodeUniform30 );
	directDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst27 = clamp( dot( positionViewDirection, normalize( ( nodeConst26 + positionViewDirection ) ) ), 0.0, 1.0 );
	let nodeConst28 = exp2( ( ( ( nodeConst27 * -5.55473 ) - 6.98316 ) * nodeConst27 ) );
	directDiffuse = ( directDiffuse + ( ( nodeVar15 * ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) ) ) * ( vec3<f32>( 1.0 ) - ( ( SpecularColor * vec3<f32>( ( 1.0 - nodeConst28 ) ) ) + vec3<f32>( ( SpecularF90 * nodeConst28 ) ) ) ) ) );
	directSpecular = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst29 = normalize( ( nodeConst26 + positionViewDirection ) );
	let nodeConst30 = clamp( dot( positionViewDirection, nodeConst29 ), 0.0, 1.0 );
	let nodeConst31 = exp2( ( ( ( nodeConst30 * -5.55473 ) - 6.98316 ) * nodeConst30 ) );
	let nodeConst32 = max( Roughness, 0.045 );
	let nodeConst33 = ( nodeConst32 * nodeConst32 );
	directSpecular = ( directSpecular + ( ( nodeVar15 * ( ( ( ( SpecularColorBlended * vec3<f32>( ( 1.0 - nodeConst31 ) ) ) + vec3<f32>( ( SpecularF90 * nodeConst31 ) ) ) * vec3<f32>( fn110( nodeConst33, clamp( dot( normalView, nodeConst26 ), 0.0, 1.0 ), clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) ) ) ) * vec3<f32>( fn112( nodeConst33, clamp( dot( normalView, nodeConst29 ), 0.0, 1.0 ) ) ) ) ) * multiScatteringCompensation ) );
	irradiance = vec3<f32>( 0.0, 0.0, 0.0 );
	irradiance = ( irradiance + render.nodeUniform31 );
	radiance = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst34 = normalize( ( render.cameraWorldMatrix * vec4<f32>( normalize( mix( reflect( ( - positionViewDirection ), normalView ), normalView, ( ( ( Roughness * Roughness ) * Roughness ) * Roughness ) ) ), 0.0 ) ).xyz );
	let nodeConst35 = ( object.nodeUniform33 * vec4<f32>( nodeConst34, 1.0 ) );
	let nodeConst36 = clamp( Roughness, 0.0, 1.0 );
	nodeVar16 = textureSampleLevel( nodeUniform32, nodeUniform32_sampler, vec3<f32>( ( - nodeConst35.x ), nodeConst35.yz ), ( ( object.nodeUniform35 * nodeConst36 ) * ( 2.0 - nodeConst36 ) ) );
	radiance = ( radiance + ( nodeVar16.xyz * vec3<f32>( object.nodeUniform36 ) ) );
	iblIrradiance = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst37 = ( object.nodeUniform33 * vec4<f32>( normalWorld, 1.0 ) );
	let nodeConst38 = clamp( 1.0, 0.0, 1.0 );
	nodeVar17 = textureSampleLevel( nodeUniform32, nodeUniform32_sampler, vec3<f32>( ( - nodeConst37.x ), nodeConst37.yz ), ( ( object.nodeUniform35 * nodeConst38 ) * ( 2.0 - nodeConst38 ) ) );
	iblIrradiance = ( iblIrradiance + ( ( nodeVar17.xyz * vec3<f32>( 3.141592653589793 ) ) * vec3<f32>( object.nodeUniform36 ) ) );
	nodeVar18 = ( ( irradiance * ( DiffuseContribution * vec3<f32>( 0.3183098861837907 ) ) ) * ( vec3<f32>( 1.0 ) - ( singleScatteringDielectric + multiScatteringDielectric ) ) );
	indirectDiffuse = vec3<f32>( 0.0, 0.0, 0.0 );
	indirectDiffuse = ( indirectDiffuse + nodeVar18 );
	singleScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );
	multiScatteringMetallic = vec3<f32>( 0.0, 0.0, 0.0 );
	let nodeConst39 = ( ( DiffuseColor.xyz * vec3<f32>( dfg.x ) ) + vec3<f32>( ( SpecularF90 * dfg.y ) ) );
	singleScatteringMetallic = ( singleScatteringMetallic + nodeConst39 );
	let nodeConst40 = ( DiffuseColor.xyz + ( ( vec3<f32>( 1.0 ) - DiffuseColor.xyz ) * vec3<f32>( 0.047619 ) ) );
	let nodeConst41 = ( 1.0 - ( dfg.x + dfg.y ) );
	multiScatteringMetallic = ( multiScatteringMetallic + ( ( ( nodeConst39 * nodeConst40 ) / ( vec3<f32>( 1.0 ) - ( vec3<f32>( nodeConst41 ) * nodeConst40 ) ) ) * vec3<f32>( nodeConst41 ) ) );
	let nodeConst42 = ( iblIrradiance * vec3<f32>( 0.3183098861837907 ) );
	nodeVar19 = ( ( radiance * mix( singleScatteringDielectric, singleScatteringMetallic, Metalness ) ) + ( mix( multiScatteringDielectric, multiScatteringMetallic, Metalness ) * nodeConst42 ) );
	nodeVar20 = ( ( DiffuseContribution * ( vec3<f32>( 1.0 ) - ( singleScatteringDielectric + multiScatteringDielectric ) ) ) * nodeConst42 );
	indirectSpecular = vec3<f32>( 0.0, 0.0, 0.0 );
	indirectSpecular = ( indirectSpecular + nodeVar19 );
	indirectDiffuse = ( indirectDiffuse + nodeVar20 );
	ambientOcclusion = 1.0;
	indirectDiffuse = ( indirectDiffuse * vec3<f32>( ambientOcclusion ) );
	indirectSpecular = ( indirectSpecular * vec3<f32>( clamp( ( ambientOcclusion - ( 1.0 - pow( ( clamp( dot( normalView, positionViewDirection ), 0.0, 1.0 ) + ambientOcclusion ), exp2( ( - ( 1.0 - ( Roughness * -16.0 ) ) ) ) ) ) ), 0.0, 1.0 ) ) );
	totalDiffuse = mix( vec4<f32>( ( directDiffuse + indirectDiffuse ), 1.0 ), nodeConst22, Transmission ).xyz;
	totalSpecular = ( directSpecular + indirectSpecular );
	outgoingLight = ( totalDiffuse + totalSpecular );
	let nodeConst43 = max( vec4<f32>( ( outgoingLight + EmissiveColor ), DiffuseColor.w ), vec4<f32>( 0.0 ) );
	Output = nodeConst43;

	// result

	output.color = nodeConst43;

	return output;

}
